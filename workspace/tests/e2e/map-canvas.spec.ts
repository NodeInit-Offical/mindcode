/// <reference lib="dom" />

import { join } from "node:path";
import { type Page, _electron as electron, expect, test } from "@playwright/test";
import type { MapOp } from "../../src/design/types";
import type { MindCodeApi } from "../../src/shared/ipc";
import { buildEnvironment, createTemporaryHome, removeTemporaryHome } from "./support/environment";

interface MapCanvasApi {
    snapshot(): {
        phase: "loading" | "layout" | "ready" | "error";
        view: string;
        revision: number | null;
        totalNodes: number;
        visibleNodes: number;
        renderedNodes: number;
        layoutMs: number;
        viewport: { x: number; y: number; zoom: number };
        error: string | null;
    };
    runSample(options?: { mode?: "pan" | "zoom"; durationMs?: number }): Promise<{
        mode: "pan" | "zoom";
        fps: number;
        frames: number;
        durationMs: number;
        maxFrameGapMs: number;
        renderedNodes: number;
        zoom: number;
    }>;
}

interface MapCanvasWindow extends Window {
    mindcode: MindCodeApi;
    __mindcodeMapCanvas?: MapCanvasApi;
}

async function createDesignWorkspace(page: Page, home: string): Promise<string> {
    await page
        .getByTestId("welcome-page")
        .getByRole("button", { name: /^新建工作区/ })
        .click();
    await expect(page.getByTestId("create-workspace-dialog")).toBeVisible();
    await page.getByLabel("名称").fill("map-perf");
    await page.getByLabel("位置").fill(join(home, "projects"));
    await page.getByRole("button", { name: "下一步" }).click();
    await page.getByRole("button", { name: "下一步" }).click();
    await page.getByRole("button", { name: "创建并进入" }).click();
    await expect(page.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true");
    return join(home, "projects", "map-perf");
}

test("真实总图：1000 节点本地布局、视图与帧率", async () => {
    test.setTimeout(180_000);
    const home = createTemporaryHome();
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: buildEnvironment(home),
    });

    try {
        const page = await app.firstWindow();
        const workspacePath = await createDesignWorkspace(page, home);

        // 切到对话页后再批量写入，避免每批补丁都触发一次总图重载与布局。
        await page.getByTestId("tab-chat").click();
        await expect(page.getByTestId("tab-chat")).toHaveAttribute("aria-selected", "true");

        const revision = await page.evaluate(
            async ({ path }) => {
                const api = (window as unknown as MapCanvasWindow).mindcode;
                if (!api) {
                    throw new Error("window.mindcode 未暴露");
                }
                let current = 0;
                for (let batch = 0; batch < 5; batch += 1) {
                    const ops: MapOp[] = [];
                    for (let index = 0; index < 200; index += 1) {
                        const serial = batch * 200 + index + 1;
                        ops.push({
                            op: "add",
                            parentId: "n_func",
                            node: { type: "functionGroup", name: `压测节点 ${String(serial).padStart(4, "0")}` },
                        });
                    }
                    const result = await api.map.applyPatch({
                        workspacePath: path,
                        ops,
                        scope: "function",
                        expectedRevision: current,
                        message: `压测批次 ${batch + 1}`,
                    });
                    if (!result.ok) {
                        throw new Error(`${result.error.code}: ${result.error.message}`);
                    }
                    if (result.data.errors.length > 0) {
                        throw new Error(`补丁引入校验错误：${result.data.errors[0]?.message ?? ""}`);
                    }
                    current = result.data.revision;
                }
                return current;
            },
            { path: workspacePath },
        );
        expect(revision).toBe(5);

        await page.getByTestId("tab-map").click();
        await expect(page.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true");

        await page.waitForFunction(
            () => {
                const api = (window as unknown as MapCanvasWindow).__mindcodeMapCanvas;
                return api?.snapshot().phase === "ready" && api.snapshot().totalNodes >= 1005;
            },
            undefined,
            { timeout: 120_000 },
        );
        // 等首批可见节点完成挂载，再开始采样。
        await page.waitForTimeout(600);

        const snapshot = await page.evaluate(() => {
            const api = (window as unknown as MapCanvasWindow).__mindcodeMapCanvas;
            if (!api) {
                throw new Error("总图测试 API 未挂载");
            }
            return api.snapshot();
        });
        expect(snapshot.phase, snapshot.error ?? "").toBe("ready");
        expect(snapshot.totalNodes).toBe(1005);
        expect(snapshot.visibleNodes).toBe(1004);
        expect(snapshot.renderedNodes).toBeGreaterThan(0);
        expect(snapshot.renderedNodes).toBeLessThan(1004);
        expect(snapshot.layoutMs).toBeGreaterThan(0);

        // 真实总图也必须画出层级连线，而不是只有节点。
        await expect.poll(() => page.locator(".react-flow__edge-path").count()).toBeGreaterThan(0);

        // 全览时所有节点都进入视口，覆盖 1000 节点同时渲染的极端场景。
        await page.getByRole("button", { name: "适应画布" }).click();
        await page.waitForTimeout(900);
        const overview = await page.evaluate(() => {
            const api = (window as unknown as MapCanvasWindow).__mindcodeMapCanvas;
            if (!api) {
                throw new Error("总图测试 API 未挂载");
            }
            return api.snapshot();
        });
        expect(overview.renderedNodes).toBeGreaterThan(300);
        expect(
            await page.evaluate(() => window.document.querySelector(".mc-mapcanvas")?.classList.contains("is-far")),
        ).toBe(true);

        // 远景 LOD 只能隐藏视觉细节，不能对连线锚点 Handle 使用 display: none，
        // 否则 React Flow 会量到 0/错误坐标，放大后新挂载节点之间的连线会消失。
        const farHandleDisplays = await page.evaluate(() =>
            Array.from(window.document.querySelectorAll<HTMLElement>(".mc-mapcanvas .react-flow__handle")).map(
                (handle) => getComputedStyle(handle).display,
            ),
        );
        expect(farHandleDisplays.length).toBeGreaterThan(0);
        expect(farHandleDisplays.every((display) => display !== "none")).toBe(true);

        // 密集图远景的边 LOD 必须实际生效：根节点同时带 is-far 与 is-dense，且不渲染连线。
        const farRootClasses = await page.evaluate(
            () => window.document.querySelector(".mc-mapcanvas")?.className ?? "",
        );
        const farEdgeCount = await page.evaluate(
            () => window.document.querySelectorAll(".mc-mapcanvas .react-flow__edge").length,
        );
        console.log(`[map-lod] classes=${farRootClasses} edges=${farEdgeCount}`);
        expect(farRootClasses).toContain("is-far");
        expect(farRootClasses).toContain("is-dense");
        expect(farEdgeCount).toBe(0);

        const pan = await page.evaluate(async () => {
            const api = (window as unknown as MapCanvasWindow).__mindcodeMapCanvas;
            if (!api) {
                throw new Error("总图测试 API 未挂载");
            }
            return api.runSample({ mode: "pan", durationMs: 2_000 });
        });
        console.log(`[map-pan] fps=${pan.fps} maxGap=${pan.maxFrameGapMs}ms`);
        expect(pan.fps).toBeGreaterThanOrEqual(45);
        expect(pan.maxFrameGapMs).toBeLessThan(250);

        const zoom = await page.evaluate(async () => {
            const api = (window as unknown as MapCanvasWindow).__mindcodeMapCanvas;
            if (!api) {
                throw new Error("总图测试 API 未挂载");
            }
            return api.runSample({ mode: "zoom", durationMs: 2_000 });
        });
        // 缩放时名称与徽标随视口重绘，比平移多一层文本布局开销；40fps 作为下限足以区分卡顿。
        console.log(`[map-zoom] fps=${zoom.fps}`);
        expect(zoom.fps).toBeGreaterThanOrEqual(40);

        // 从结构树定位到一个压测节点，画布会放大到可读级别并恢复缩略图。
        const nodeRow = page.locator('[data-testid^="map-tree-node-"]').filter({ hasText: "压测节点 0001" }).first();
        await nodeRow.click();
        await page.waitForFunction(
            () => {
                const api = (window as unknown as MapCanvasWindow).__mindcodeMapCanvas;
                return (api?.snapshot().viewport.zoom ?? 0) >= 0.35 && (api?.snapshot().renderedNodes ?? 0) > 0;
            },
            undefined,
            { timeout: 30_000 },
        );
        const zoomed = await page.evaluate(() => {
            const api = (window as unknown as MapCanvasWindow).__mindcodeMapCanvas;
            if (!api) {
                throw new Error("总图测试 API 未挂载");
            }
            return api.snapshot();
        });
        await expect(page.getByTestId("rf__minimap")).toBeVisible();
        expect(
            await page.evaluate(() => window.document.querySelector(".mc-mapcanvas")?.classList.contains("is-far")),
        ).toBe(false);
        // 放大到可读级别后连线必须恢复：原缺陷是远景隐藏 Handle 导致锚点测量错误，放大后连线消失。
        await expect
            .poll(() => page.locator(".mc-mapcanvas .react-flow__edge-path").count(), { timeout: 10_000 })
            .toBeGreaterThan(0);
        const zoomedPan = await page.evaluate(async () => {
            const api = (window as unknown as MapCanvasWindow).__mindcodeMapCanvas;
            if (!api) {
                throw new Error("总图测试 API 未挂载");
            }
            return api.runSample({ mode: "pan", durationMs: 1_200 });
        });
        expect(zoomedPan.fps).toBeGreaterThanOrEqual(45);
        console.log(
            `[map-zoomed] zoom=${zoomed.viewport.zoom} rendered=${zoomed.renderedNodes} pan=${zoomedPan.fps}fps`,
        );

        // 新增子节点（文档变更）只重新布局，不得把已缩放/平移的视口重置回默认位置。
        if (zoomed.revision === null) {
            throw new Error("总图快照缺少 revision，无法校验补丁前后的视口");
        }
        const beforePatch = await page.evaluate(() => {
            const api = (window as unknown as MapCanvasWindow).__mindcodeMapCanvas;
            if (!api) {
                throw new Error("总图测试 API 未挂载");
            }
            return api.snapshot().viewport;
        });
        const patchedRevision = await page.evaluate(
            async ({ path, revision }) => {
                const api = (window as unknown as MapCanvasWindow).mindcode;
                const result = await api.map.applyPatch({
                    workspacePath: path,
                    ops: [
                        {
                            op: "add",
                            parentId: "n_func",
                            node: { type: "functionGroup", name: "视口保持回归节点" },
                        },
                    ],
                    scope: "function",
                    expectedRevision: revision,
                    message: "视口保持回归",
                });
                if (!result.ok) {
                    throw new Error(`${result.error.code}: ${result.error.message}`);
                }
                if (result.data.errors.length > 0) {
                    throw new Error(`补丁引入校验错误：${result.data.errors[0]?.message ?? ""}`);
                }
                return result.data.revision;
            },
            { path: workspacePath, revision: zoomed.revision },
        );
        await page.waitForFunction(
            (revision) => {
                const api = (window as unknown as MapCanvasWindow).__mindcodeMapCanvas;
                return api?.snapshot().phase === "ready" && api.snapshot().revision === revision;
            },
            patchedRevision,
            { timeout: 60_000 },
        );
        const afterPatch = await page.evaluate(() => {
            const api = (window as unknown as MapCanvasWindow).__mindcodeMapCanvas;
            if (!api) {
                throw new Error("总图测试 API 未挂载");
            }
            return api.snapshot();
        });
        expect(afterPatch.totalNodes).toBe(1006);
        expect(Math.abs(afterPatch.viewport.x - beforePatch.x)).toBeLessThan(1);
        expect(Math.abs(afterPatch.viewport.y - beforePatch.y)).toBeLessThan(1);
        expect(Math.abs(afterPatch.viewport.zoom - beforePatch.zoom)).toBeLessThan(0.001);

        console.log(
            `[map] layout=${snapshot.layoutMs}ms visible=${snapshot.visibleNodes} ` +
                `rendered=${snapshot.renderedNodes} overviewRendered=${overview.renderedNodes} ` +
                `pan=${pan.fps}fps zoom=${zoom.fps}fps ` +
                `maxGap=${pan.maxFrameGapMs}ms`,
        );
    } finally {
        await app.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});

import { join } from "node:path";
import { type ElectronApplication, _electron as electron, expect, test } from "@playwright/test";
import { buildEnvironment, createTemporaryHome, removeTemporaryHome } from "./support/environment";

interface SpikeSample {
    mode: "pan" | "zoom" | "fit";
    fps: number;
    frames: number;
    durationMs: number;
    maxFrameGapMs: number;
    visibleNodes: number;
    zoom: number;
}

interface SpikeSnapshot {
    phase: "idle" | "layout" | "ready" | "error";
    nodeCount: number;
    edgeCount: number;
    hierarchyEdges: number;
    linkEdges: number;
    layoutMs: number;
    layoutMaxGapMs: number;
    heapUsedMb: number | null;
    viewport: { x: number; y: number; zoom: number };
    visibleNodes: number;
    selectedId: string | null;
    samples: SpikeSample[];
    error: string | null;
}

interface SpikeApi {
    snapshot(): SpikeSnapshot;
    runSample(options?: { mode?: SpikeSample["mode"]; durationMs?: number }): Promise<SpikeSample>;
    selectNode(id: string): void;
    fitAll(): Promise<void>;
}

interface SpikeWindow {
    __mindcodeCanvasSpike?: SpikeApi;
}

interface AppMemory {
    rendererPrivateMb: number;
    totalPrivateMb: number;
    totalMb: number;
    processes: Array<{ type: string; pid: number; workingSetMb: number; privateMb: number }>;
}

async function readAppMemory(app: ElectronApplication): Promise<AppMemory> {
    return app.evaluate(({ app: electronApp }) => {
        const metrics = electronApp.getAppMetrics();
        const processes = metrics.map((metric) => ({
            type: metric.type,
            pid: metric.pid,
            workingSetMb: Math.round((metric.memory?.workingSetSize ?? 0) / 1024),
            privateMb: Math.round((metric.memory?.privateBytes ?? 0) / 1024),
        }));
        const renderer = metrics.find((metric) => metric.type === "Tab" && metric.memory?.privateBytes !== undefined);
        if (!renderer) {
            throw new Error("未找到渲染进程 (type=Tab) 的 privateBytes 指标");
        }
        return {
            rendererPrivateMb: Math.round((renderer.memory?.privateBytes ?? 0) / 1024),
            totalPrivateMb: processes.reduce((sum, process) => sum + process.privateMb, 0),
            totalMb: processes.reduce((sum, process) => sum + process.workingSetMb, 0),
            processes,
        };
    });
}

test("1000 节点画布：Worker 布局、视口渲染与帧率基线", async () => {
    test.setTimeout(180_000);
    const home = createTemporaryHome();
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: { ...buildEnvironment(home), MINDCODE_SPIKE_VIEW: "canvas-spike" },
    });

    try {
        const page = await app.firstWindow();
        page.on("console", (message) => {
            if (message.type() === "error" || message.type() === "warning") {
                console.log(`[renderer:${message.type()}] ${message.text()}`);
            }
        });
        page.on("pageerror", (error) => console.log(`[renderer:pageerror] ${error.message}`));
        await page.bringToFront();
        await page.waitForLoadState("domcontentloaded");
        await expect(page.getByTestId("canvas-spike")).toBeVisible();

        await app.evaluate(({ BrowserWindow }) => {
            BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800);
        });
        await page.waitForTimeout(300);

        const shell = await page.evaluate(() => {
            const topbar = document.querySelector(".spike-topbar") as HTMLElement | null;
            const statusbar = document.querySelector(".spike-statusbar") as HTMLElement | null;
            return {
                innerWidth: window.innerWidth,
                innerHeight: window.innerHeight,
                documentOverflowX: document.documentElement.scrollWidth - window.innerWidth,
                documentOverflowY: document.documentElement.scrollHeight - window.innerHeight,
                topbarOverflow: topbar ? topbar.scrollWidth - topbar.clientWidth : -1,
                statusbarOverflow: statusbar ? statusbar.scrollWidth - statusbar.clientWidth : -1,
            };
        });
        expect(shell.innerWidth).toBeGreaterThanOrEqual(1280);
        expect(shell.innerHeight).toBeGreaterThanOrEqual(800);
        expect(shell.documentOverflowX).toBeLessThanOrEqual(1);
        expect(shell.documentOverflowY).toBeLessThanOrEqual(1);
        expect(shell.topbarOverflow).toBeLessThanOrEqual(1);
        expect(shell.statusbarOverflow).toBeLessThanOrEqual(1);

        await page.waitForFunction(
            () => {
                const api = (window as unknown as SpikeWindow).__mindcodeCanvasSpike;
                const snapshot = api?.snapshot();
                return snapshot?.phase === "ready" || snapshot?.phase === "error";
            },
            undefined,
            { timeout: 120_000 },
        );

        const initial = await page.evaluate(() => {
            const api = (window as unknown as SpikeWindow).__mindcodeCanvasSpike;
            if (!api) {
                throw new Error("画布测试 API 未挂载");
            }
            return api.snapshot();
        });
        expect(initial.phase, initial.error ?? "").toBe("ready");

        // 等初始视口生效且 React Flow 完成首批测量；首次提交可能短暂渲染全部节点。
        await page.waitForFunction(
            () => {
                const api = (window as unknown as SpikeWindow).__mindcodeCanvasSpike;
                const current = api?.snapshot();
                const rendered = document.querySelectorAll(".react-flow__node").length;
                return current?.viewport.zoom === 0.65 && rendered > 0 && rendered < 1000;
            },
            undefined,
            { timeout: 30_000 },
        );

        const snapshot = await page.evaluate(() => {
            const api = (window as unknown as SpikeWindow).__mindcodeCanvasSpike;
            if (!api) {
                throw new Error("画布测试 API 未挂载");
            }
            return api.snapshot();
        });

        expect(snapshot.phase, snapshot.error ?? "").toBe("ready");
        expect(snapshot.nodeCount).toBe(1000);
        expect(snapshot.edgeCount).toBe(2000);
        expect(snapshot.hierarchyEdges).toBe(1700);
        expect(snapshot.linkEdges).toBe(300);
        expect(snapshot.layoutMs).toBeGreaterThan(0);
        expect(snapshot.layoutMaxGapMs).toBeLessThan(500);
        expect(snapshot.visibleNodes).toBeGreaterThan(0);
        expect(snapshot.visibleNodes).toBeLessThan(1000);

        const memoryReady = await readAppMemory(app);

        const pan = await page.evaluate(async () => {
            const api = (window as unknown as SpikeWindow).__mindcodeCanvasSpike;
            if (!api) {
                throw new Error("画布测试 API 未挂载");
            }
            return api.runSample({ mode: "pan", durationMs: 2_000 });
        });
        expect(pan.fps).toBeGreaterThanOrEqual(30);
        expect(pan.maxFrameGapMs).toBeLessThan(250);

        const zoom = await page.evaluate(async () => {
            const api = (window as unknown as SpikeWindow).__mindcodeCanvasSpike;
            if (!api) {
                throw new Error("画布测试 API 未挂载");
            }
            return api.runSample({ mode: "zoom", durationMs: 2_000 });
        });
        expect(zoom.fps).toBeGreaterThanOrEqual(30);

        // 全览时 1000 节点同时可见，只记录不设门槛，作为 M4 折叠/分层的优化基线。
        const fit = await page.evaluate(async () => {
            const api = (window as unknown as SpikeWindow).__mindcodeCanvasSpike;
            if (!api) {
                throw new Error("画布测试 API 未挂载");
            }
            return api.runSample({ mode: "fit", durationMs: 2_000 });
        });
        expect(fit.visibleNodes).toBeGreaterThan(500);

        const fitSnapshot = await page.evaluate(() => {
            const api = (window as unknown as SpikeWindow).__mindcodeCanvasSpike;
            if (!api) {
                throw new Error("画布测试 API 未挂载");
            }
            return api.snapshot();
        });
        const memoryFit = await readAppMemory(app);
        // NFR-P-05 的正式门禁在 M4（perf baseline v2）；这里只防渲染进程私有内存异常膨胀。
        // 本机基线：私有内存常规约 135MB、全览约 160MB；RSS 仅记录。
        expect(memoryReady.rendererPrivateMb).toBeGreaterThan(0);
        expect(memoryReady.rendererPrivateMb).toBeLessThan(400);

        console.log(
            `[spike] layout=${snapshot.layoutMs}ms maxGap=${snapshot.layoutMaxGapMs}ms ` +
                `pan=${pan.fps}fps zoom=${zoom.fps}fps fit=${fit.fps}fps ` +
                `fitVisible=${fit.visibleNodes} heap=${fitSnapshot.heapUsedMb ?? "?"}MB ` +
                `privateReady=${memoryReady.rendererPrivateMb}MB privateFit=${memoryFit.rendererPrivateMb}MB ` +
                `totalPrivateReady=${memoryReady.totalPrivateMb}MB totalPrivateFit=${memoryFit.totalPrivateMb}MB ` +
                `rssReady=${memoryReady.totalMb}MB rssFit=${memoryFit.totalMb}MB ` +
                `processes=${memoryFit.processes.map((process) => `${process.type}:${process.workingSetMb}`).join(",")}`,
        );
    } finally {
        await app.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});

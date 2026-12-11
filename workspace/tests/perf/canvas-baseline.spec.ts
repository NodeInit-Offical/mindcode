import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import { type ElectronApplication, _electron as electron, expect, test } from "@playwright/test";
import { buildEnvironment, createTemporaryHome, removeTemporaryHome } from "../e2e/support/environment";

const BASELINE_PATH = join(process.cwd(), "tests", "perf", "baseline.json");
const REPORT_PATH = join(process.cwd(), "tests", "perf", "reports", "latest.json");
const TOLERANCE = 0.2;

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
    layoutMs: number;
    layoutMaxGapMs: number;
    heapUsedMb: number | null;
    viewport: { x: number; y: number; zoom: number };
    visibleNodes: number;
    error: string | null;
}

interface SpikeWindow extends Window {
    __mindcodeCanvasSpike?: {
        snapshot(): SpikeSnapshot;
        runSample(options?: { mode?: SpikeSample["mode"]; durationMs?: number }): Promise<SpikeSample>;
    };
}

interface AppMemory {
    rendererPrivateMb: number;
    totalPrivateMb: number;
    totalWorkingSetMb: number;
    processes: Array<{ type: string; pid: number; workingSetMb: number; privateMb: number }>;
}

interface PerfMeasurements {
    startupMs: number;
    layoutMs: number;
    layoutMaxGapMs: number;
    panFps: number;
    panMaxGapMs: number;
    zoomFps: number;
    fitFps: number;
    privateReadyMb: number;
    privateFitMb: number;
    totalPrivateReadyMb: number;
    totalPrivateFitMb: number;
    rssReadyMb: number;
    rssFitMb: number;
}

interface PerfBaseline {
    version: number;
    recordedAt: string;
    environment: Record<string, string | number>;
    measurements: PerfMeasurements;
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
            totalPrivateMb: processes.reduce((sum, item) => sum + item.privateMb, 0),
            totalWorkingSetMb: processes.reduce((sum, item) => sum + item.workingSetMb, 0),
            processes,
        };
    });
}

function readBaseline(): PerfBaseline | null {
    if (!existsSync(BASELINE_PATH)) {
        return null;
    }
    const parsed = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Partial<PerfBaseline>;
    if (parsed.version === 1 && process.env.MINDCODE_PERF_UPDATE === "1") {
        // 允许用更新开关主动重录过期 v1 基线。
        return null;
    }
    if (parsed.version !== 2 || !parsed.measurements || !parsed.recordedAt) {
        throw new Error(
            "tests/perf/baseline.json 需要 version=2、recordedAt 与 measurements；v1 已过期，请用 MINDCODE_PERF_UPDATE=1 重录",
        );
    }
    return parsed as PerfBaseline;
}

function limitText(value: number, unit: string): string {
    return `${Number(value.toFixed(1))}${unit}`;
}

test("1000 节点画布性能基线：启动、布局、平移/缩放/全览与内存", async () => {
    test.setTimeout(180_000);
    const home = createTemporaryHome();
    const startedAt = Date.now();
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: { ...buildEnvironment(home), MINDCODE_SPIKE_VIEW: "canvas-spike" },
    });

    try {
        const page = await app.firstWindow();
        await page.bringToFront();
        await expect(page.getByTestId("canvas-spike")).toBeVisible();
        const startupMs = Date.now() - startedAt;
        const electronVersion = (await app.evaluate(() => process.versions.electron)) ?? "unknown";

        await app.evaluate(({ BrowserWindow }) => {
            const window = BrowserWindow.getAllWindows()[0];
            window?.webContents.setBackgroundThrottling(false);
            window?.show();
            window?.focus();
            window?.setContentSize(1280, 800);
        });
        await page.waitForFunction(() => window.innerWidth >= 1280 && window.innerHeight >= 800);
        await page.waitForTimeout(300);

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
        expect(initial.nodeCount).toBe(1000);
        expect(initial.edgeCount).toBe(2000);

        // 等初始视口生效且 React Flow 完成首批测量，再开始采样。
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
        const zoom = await page.evaluate(async () => {
            const api = (window as unknown as SpikeWindow).__mindcodeCanvasSpike;
            if (!api) {
                throw new Error("画布测试 API 未挂载");
            }
            return api.runSample({ mode: "zoom", durationMs: 2_000 });
        });
        const fit = await page.evaluate(async () => {
            const api = (window as unknown as SpikeWindow).__mindcodeCanvasSpike;
            if (!api) {
                throw new Error("画布测试 API 未挂载");
            }
            return api.runSample({ mode: "fit", durationMs: 2_000 });
        });
        expect(fit.visibleNodes).toBeGreaterThan(500);
        const memoryFit = await readAppMemory(app);

        const measurements: PerfMeasurements = {
            startupMs,
            layoutMs: Math.round(snapshot.layoutMs),
            layoutMaxGapMs: Math.round(snapshot.layoutMaxGapMs),
            panFps: Number(pan.fps.toFixed(1)),
            panMaxGapMs: Math.round(pan.maxFrameGapMs),
            zoomFps: Number(zoom.fps.toFixed(1)),
            fitFps: Number(fit.fps.toFixed(1)),
            privateReadyMb: memoryReady.rendererPrivateMb,
            privateFitMb: memoryFit.rendererPrivateMb,
            totalPrivateReadyMb: memoryReady.totalPrivateMb,
            totalPrivateFitMb: memoryFit.totalPrivateMb,
            rssReadyMb: memoryReady.totalWorkingSetMb,
            rssFitMb: memoryFit.totalWorkingSetMb,
        };
        const environment = {
            platform: process.platform,
            release: release(),
            arch: process.arch,
            electron: electronVersion,
            window: "1280x800",
            view: "canvas-spike",
            nodeCount: snapshot.nodeCount,
            edgeCount: snapshot.edgeCount,
        };

        const failures: string[] = [];
        if (measurements.panFps < 30) {
            failures.push(`平移 ${limitText(measurements.panFps, "fps")} 低于绝对下限 30fps`);
        }
        if (measurements.zoomFps < 30) {
            failures.push(`缩放 ${limitText(measurements.zoomFps, "fps")} 低于绝对下限 30fps`);
        }
        if (measurements.panMaxGapMs > 250) {
            failures.push(`平移最大帧间隔 ${measurements.panMaxGapMs}ms 超过 250ms`);
        }
        if (measurements.layoutMaxGapMs > 500) {
            failures.push(`布局最大主线程停顿 ${measurements.layoutMaxGapMs}ms 超过 500ms`);
        }

        const baseline = readBaseline();
        const recording = baseline === null || process.env.MINDCODE_PERF_UPDATE === "1";
        let limits: Record<string, number> = {
            panFps: 30,
            zoomFps: 30,
            panMaxGapMs: 250,
            layoutMaxGapMs: 500,
        };

        if (recording || baseline === null) {
            if (failures.length === 0) {
                const next: PerfBaseline = {
                    version: 2,
                    recordedAt: new Date().toISOString(),
                    environment,
                    measurements,
                };
                writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 4)}\n`, "utf8");
                console.log(`[perf] 已记录性能基线 v2：${BASELINE_PATH}`);
            }
        } else {
            const thresholds = {
                startupMs: Math.max(Math.round(baseline.measurements.startupMs * (1 + TOLERANCE)), 1_500),
                layoutMs: Math.max(Math.round(baseline.measurements.layoutMs * (1 + TOLERANCE)), 3_000),
                layoutMaxGapMs: Math.max(Math.round(baseline.measurements.layoutMaxGapMs * (1 + TOLERANCE)), 100),
                panFps: Number((baseline.measurements.panFps * (1 - TOLERANCE)).toFixed(1)),
                panMaxGapMs: Math.max(Math.round(baseline.measurements.panMaxGapMs * (1 + TOLERANCE)), 200),
                zoomFps: Number((baseline.measurements.zoomFps * (1 - TOLERANCE)).toFixed(1)),
                fitFps: Number((baseline.measurements.fitFps * (1 - TOLERANCE)).toFixed(1)),
                privateReadyMb: Math.round(baseline.measurements.privateReadyMb * (1 + TOLERANCE)),
                privateFitMb: Math.round(baseline.measurements.privateFitMb * (1 + TOLERANCE)),
            };
            limits = thresholds;
            const compare = (name: string, actual: number, limit: number, unit: string, lowerIsWorse = false) => {
                if (!lowerIsWorse && actual > limit) {
                    failures.push(`${name} ${limitText(actual, unit)} 超过基线阈值 ${limitText(limit, unit)}`);
                }
                if (lowerIsWorse && actual < limit) {
                    failures.push(`${name} ${limitText(actual, unit)} 低于基线阈值 ${limitText(limit, unit)}`);
                }
            };
            compare("启动耗时", measurements.startupMs, thresholds.startupMs, "ms");
            compare("布局耗时", measurements.layoutMs, thresholds.layoutMs, "ms");
            compare("布局最大停顿", measurements.layoutMaxGapMs, thresholds.layoutMaxGapMs, "ms");
            compare("平移帧率", measurements.panFps, thresholds.panFps, "fps", true);
            compare("平移最大帧间隔", measurements.panMaxGapMs, thresholds.panMaxGapMs, "ms");
            compare("缩放帧率", measurements.zoomFps, thresholds.zoomFps, "fps", true);
            compare("全览帧率", measurements.fitFps, thresholds.fitFps, "fps", true);
            compare("常规视口私有内存", measurements.privateReadyMb, thresholds.privateReadyMb, "MB");
            compare("全览私有内存", measurements.privateFitMb, thresholds.privateFitMb, "MB");
        }

        mkdirSync(join(process.cwd(), "tests", "perf", "reports"), { recursive: true });
        const report = {
            mode: recording ? "recorded" : "compared",
            checkedAt: new Date().toISOString(),
            environment,
            baseline: baseline ? { recordedAt: baseline.recordedAt, measurements: baseline.measurements } : null,
            measurements,
            memory: {
                ready: memoryReady,
                fit: memoryFit,
            },
            limits,
            tolerance: TOLERANCE,
            failures,
            passed: failures.length === 0,
        };
        writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 4)}\n`, "utf8");

        console.log(
            `[perf] startup=${measurements.startupMs}ms layout=${measurements.layoutMs}ms ` +
                `pan=${measurements.panFps}fps zoom=${measurements.zoomFps}fps fit=${measurements.fitFps}fps ` +
                `privateReady=${measurements.privateReadyMb}MB privateFit=${measurements.privateFitMb}MB ` +
                `totalPrivateReady=${measurements.totalPrivateReadyMb}MB totalPrivateFit=${measurements.totalPrivateFitMb}MB ` +
                `rssReady=${measurements.rssReadyMb}MB rssFit=${measurements.rssFitMb}MB`,
        );
        expect(failures, failures.join("\n")).toEqual([]);
    } finally {
        await app.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});

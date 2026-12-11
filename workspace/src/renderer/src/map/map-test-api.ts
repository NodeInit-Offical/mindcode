export type MapCanvasSampleMode = "pan" | "zoom";

export interface MapCanvasSample {
    mode: MapCanvasSampleMode;
    fps: number;
    frames: number;
    durationMs: number;
    maxFrameGapMs: number;
    renderedNodes: number;
    zoom: number;
}

export interface MapCanvasSnapshot {
    phase: "loading" | "layout" | "ready" | "error";
    view: string;
    revision: number | null;
    totalNodes: number;
    totalLinks: number;
    visibleNodes: number;
    visibleLinks: number;
    renderedNodes: number;
    layoutMs: number;
    viewport: { x: number; y: number; zoom: number };
    selectedId: string | null;
    error: string | null;
    /** 已测量但没有锚点的节点数；正常应为 0（见 xyflow#6102 的兜底修复）。 */
    stuckHandles: number;
}

/** 仅用于 Playwright 性能采样；页面卸载时移除。 */
export interface MapCanvasTestApi {
    snapshot(): MapCanvasSnapshot;
    runSample(options?: { mode?: MapCanvasSampleMode; durationMs?: number }): Promise<MapCanvasSample>;
    /**
     * 仅用于回归测试：注入 React Flow 受控节点测量竞态（xyflow#6102）。
     * 返回是否真的在测量后覆盖了 handleBounds；注入后需要等待画布自行恢复。
     */
    injectHandleBoundsRace(): Promise<boolean>;
}

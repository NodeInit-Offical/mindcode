export type SpikeSampleMode = "pan" | "zoom" | "fit";

export interface SpikeSample {
    mode: SpikeSampleMode;
    fps: number;
    frames: number;
    durationMs: number;
    maxFrameGapMs: number;
    visibleNodes: number;
    zoom: number;
}

export interface SpikeSnapshot {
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

export interface CanvasSpikeTestApi {
    snapshot(): SpikeSnapshot;
    runSample(options?: { mode?: SpikeSampleMode; durationMs?: number }): Promise<SpikeSample>;
    selectNode(id: string): void;
    fitAll(): Promise<void>;
}

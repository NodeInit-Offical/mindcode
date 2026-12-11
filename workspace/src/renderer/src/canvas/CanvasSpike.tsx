import {
    Background,
    Controls,
    type Edge,
    MiniMap,
    type Node,
    type NodeProps,
    type NodeTypes,
    Panel,
    ReactFlow,
    ReactFlowProvider,
    useNodesState,
    useReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { requestLayout } from "./layout-client";
import type { LayoutResponse } from "./layout-protocol";
import {
    type LaneId,
    SPIKE_NODE_HEIGHT,
    SPIKE_NODE_WIDTH,
    type SpikeEdge,
    type SpikeGraph,
    type SpikeLane,
    type SpikeNode,
    buildSpikeGraph,
    countEdgesByKind,
} from "./spike-graph";
import { buildSpikeLayoutRequest } from "./spike-layout-request";
import type { CanvasSpikeTestApi, SpikeSample, SpikeSampleMode, SpikeSnapshot } from "./spike-test-api";
import "./spike.css";

type SpikePhase = "idle" | "layout" | "ready" | "error";

interface SpikeNodeData extends Record<string, unknown> {
    label: string;
    lane: LaneId;
    kind: string;
    index: number;
}

type SpikeFlowNode = Node<SpikeNodeData, "spike">;

const INITIAL_ZOOM = 0.65;
const DEFAULT_SAMPLE_MS = 2_000;

const nodeTypes: NodeTypes = {
    spike: memo(function SpikeNodeView({ data, selected }: NodeProps<SpikeFlowNode>) {
        return (
            <div className={`spike-node spike-node--${data.lane}${selected ? " is-selected" : ""}`}>
                <span className="spike-node__kind">{data.kind}</span>
                <span className="spike-node__label">{data.label}</span>
            </div>
        );
    }),
};

function toFlowNodes(graph: SpikeGraph, layout: LayoutResponse): SpikeFlowNode[] {
    const positions = new Map(layout.positions.map((position) => [position.id, position]));
    return graph.nodes.map((node) => {
        const position = positions.get(node.id);
        return {
            id: node.id,
            type: "spike",
            position: { x: position?.x ?? 0, y: position?.y ?? 0 },
            data: {
                label: node.label,
                lane: node.lane,
                kind: node.kind,
                index: node.index,
            },
            width: SPIKE_NODE_WIDTH,
            height: SPIKE_NODE_HEIGHT,
            initialWidth: SPIKE_NODE_WIDTH,
            initialHeight: SPIKE_NODE_HEIGHT,
            style: { width: SPIKE_NODE_WIDTH, height: SPIKE_NODE_HEIGHT },
        };
    });
}

function toFlowEdges(graph: SpikeGraph): Edge[] {
    return graph.edges.map((edge: SpikeEdge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: edge.kind === "hierarchy" ? "smoothstep" : "straight",
        selectable: false,
        focusable: false,
        deletable: false,
        style:
            edge.kind === "hierarchy"
                ? { stroke: "rgba(148, 163, 184, 0.42)", strokeWidth: 1 }
                : { stroke: "rgba(100, 116, 139, 0.38)", strokeWidth: 1, strokeDasharray: "6 5" },
    }));
}

function readHeapUsedMb(): number | null {
    const memory = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory;
    if (!memory?.usedJSHeapSize) {
        return null;
    }
    return Math.round((memory.usedJSHeapSize / 1024 / 1024) * 10) / 10;
}

function startEventLoopLagProbe(intervalMs = 16): { stop(): number } {
    let last = performance.now();
    let maxGapMs = 0;
    const timer = setInterval(() => {
        const now = performance.now();
        maxGapMs = Math.max(maxGapMs, now - last);
        last = now;
    }, intervalMs);

    return {
        stop() {
            clearInterval(timer);
            return Math.round(maxGapMs * 10) / 10;
        },
    };
}

function nextFrame(): Promise<void> {
    return new Promise((resolve) => {
        requestAnimationFrame(() => resolve());
    });
}

function CanvasSpikeInner() {
    const graph = useMemo(() => buildSpikeGraph(), []);
    const edgeCounts = useMemo(() => countEdgesByKind(graph.edges), [graph]);
    const [nodes, setNodes, onNodesChange] = useNodesState<SpikeFlowNode>([]);
    const [edges, setEdges] = useState<Edge[]>([]);
    const [phase, setPhase] = useState<SpikePhase>("idle");
    const [error, setError] = useState<string | null>(null);
    const [layoutMs, setLayoutMs] = useState(0);
    const [layoutMaxGapMs, setLayoutMaxGapMs] = useState(0);
    const [selected, setSelected] = useState<SpikeNode | null>(null);
    const [samples, setSamples] = useState<SpikeSample[]>([]);
    const [lastSample, setLastSample] = useState<SpikeSample | null>(null);
    const samplesRef = useRef<SpikeSample[]>([]);
    const layoutStarted = useRef(false);
    const phaseRef = useRef<SpikePhase>("idle");
    const flow = useReactFlow<SpikeFlowNode, Edge>();

    phaseRef.current = phase;

    const runLayout = useCallback(async () => {
        setPhase("layout");
        phaseRef.current = "layout";
        setError(null);
        const layoutGraph = buildSpikeGraph();
        const lagProbe = startEventLoopLagProbe();
        try {
            const layout = await requestLayout(buildSpikeLayoutRequest(layoutGraph));
            const maxGapMs = lagProbe.stop();
            setLayoutMs(Math.round(layout.durationMs));
            setLayoutMaxGapMs(maxGapMs);
            setNodes(toFlowNodes(layoutGraph, layout));
            setEdges(toFlowEdges(layoutGraph));
            setPhase("ready");
            phaseRef.current = "ready";
        } catch (layoutError) {
            lagProbe.stop();
            const message = layoutError instanceof Error ? layoutError.message : "布局失败";
            setError(message);
            setPhase("error");
            phaseRef.current = "error";
        }
    }, [setNodes]);

    useEffect(() => {
        if (layoutStarted.current) {
            return;
        }
        layoutStarted.current = true;
        void runLayout();
    }, [runLayout]);

    useEffect(() => {
        if (phase !== "ready") {
            return;
        }
        const frame = requestAnimationFrame(() => {
            void flow.setViewport({ x: 0, y: 0, zoom: INITIAL_ZOOM }, { duration: 0 });
        });
        return () => cancelAnimationFrame(frame);
    }, [phase, flow]);

    const selectNode = useCallback(
        (nodeId: string) => {
            const node = graph.nodes.find((item) => item.id === nodeId) ?? null;
            setSelected(node);
            setNodes((current) => current.map((item) => ({ ...item, selected: item.id === nodeId })));
        },
        [graph.nodes, setNodes],
    );

    const focusNode = useCallback(
        (nodeId: string) => {
            selectNode(nodeId);
            void flow.fitView({ nodes: [{ id: nodeId }], duration: 260, padding: 2, maxZoom: 1.2 });
        },
        [flow, selectNode],
    );

    const fitAll = useCallback(async () => {
        await flow.fitView({ padding: 0.04, duration: 0 });
        await nextFrame();
    }, [flow]);

    const runSample = useCallback(
        async (options: { mode?: SpikeSampleMode; durationMs?: number } = {}): Promise<SpikeSample> => {
            if (phaseRef.current !== "ready") {
                throw new Error("画布尚未完成布局，无法采样");
            }
            const mode = options.mode ?? "pan";
            const durationMs = options.durationMs ?? DEFAULT_SAMPLE_MS;

            if (mode === "fit") {
                await flow.fitView({ padding: 0.04, duration: 0 });
                await nextFrame();
            }

            const startViewport = flow.getViewport();
            const start = performance.now();
            let last = start;
            let frames = 0;
            let maxFrameGapMs = 0;

            await new Promise<void>((resolve) => {
                const tick = (now: number): void => {
                    const gap = now - last;
                    last = now;
                    maxFrameGapMs = Math.max(maxFrameGapMs, gap);
                    frames += 1;
                    const progress = Math.min(1, (now - start) / durationMs);
                    if (mode === "pan") {
                        void flow.setViewport({ ...startViewport, x: startViewport.x + progress * 720 });
                    } else if (mode === "zoom") {
                        void flow.setViewport({
                            ...startViewport,
                            zoom: startViewport.zoom * (1 + progress * 0.6),
                        });
                    }
                    // fit 模式保持全览视口不变，只测 1000 节点同时可见时的帧率。
                    if (progress < 1) {
                        requestAnimationFrame(tick);
                    } else {
                        resolve();
                    }
                };
                requestAnimationFrame(tick);
            });

            const elapsedMs = performance.now() - start;
            const sample: SpikeSample = {
                mode,
                fps: Math.round((frames / (elapsedMs / 1000)) * 10) / 10,
                frames,
                durationMs: Math.round(elapsedMs),
                maxFrameGapMs: Math.round(maxFrameGapMs * 10) / 10,
                visibleNodes: document.querySelectorAll(".react-flow__node").length,
                zoom: Math.round(flow.getViewport().zoom * 100) / 100,
            };
            samplesRef.current = [...samplesRef.current, sample];
            setSamples([...samplesRef.current]);
            setLastSample(sample);
            return sample;
        },
        [flow],
    );

    const buildSnapshot = useCallback((): SpikeSnapshot => {
        const viewport = flow.getViewport();
        return {
            phase: phaseRef.current,
            nodeCount: nodes.length,
            edgeCount: edges.length,
            hierarchyEdges: edgeCounts.hierarchy,
            linkEdges: edgeCounts.link,
            layoutMs,
            layoutMaxGapMs,
            heapUsedMb: readHeapUsedMb(),
            viewport: {
                x: Math.round(viewport.x),
                y: Math.round(viewport.y),
                zoom: Math.round(viewport.zoom * 1000) / 1000,
            },
            visibleNodes: document.querySelectorAll(".react-flow__node").length,
            selectedId: selected?.id ?? null,
            samples: [...samplesRef.current],
            error,
        };
    }, [edgeCounts, edges.length, error, flow, layoutMaxGapMs, layoutMs, nodes.length, selected]);

    useEffect(() => {
        const api: CanvasSpikeTestApi = {
            snapshot: buildSnapshot,
            runSample,
            selectNode,
            fitAll,
        };
        window.__mindcodeCanvasSpike = api;
        return () => {
            window.__mindcodeCanvasSpike = undefined;
        };
    }, [buildSnapshot, fitAll, runSample, selectNode]);

    const totalNodes = nodes.length;
    const laneNodes = useMemo(() => {
        const grouped = new Map<LaneId, SpikeNode[]>();
        for (const node of graph.nodes) {
            const list = grouped.get(node.lane) ?? [];
            if (list.length < 8) {
                list.push(node);
            }
            grouped.set(node.lane, list);
        }
        return grouped;
    }, [graph.nodes]);

    return (
        <div className="spike-shell" data-testid="canvas-spike">
            <header className="spike-topbar">
                <div className="spike-brand">
                    <span className="spike-brand__mark">MC</span>
                    <div>
                        <strong>MindCode</strong>
                        <span className="spike-brand__sub">T0-05 · 画布性能 Spike</span>
                    </div>
                </div>
                <div className="spike-topbar__meta">
                    <span className={`spike-phase spike-phase--${phase}`}>
                        {phase === "layout"
                            ? "布局中"
                            : phase === "ready"
                              ? "已就绪"
                              : phase === "error"
                                ? "失败"
                                : "待启动"}
                    </span>
                    <span className="spike-model">mock · 无需密钥</span>
                </div>
                <div className="spike-toolbar">
                    <button type="button" className="spike-button" onClick={() => void runLayout()}>
                        重新布局
                    </button>
                    <button type="button" className="spike-button" onClick={() => void fitAll()}>
                        适应画布
                    </button>
                    <button
                        type="button"
                        className="spike-button spike-button--primary"
                        disabled={phase !== "ready"}
                        onClick={() => void runSample({ mode: "pan" })}
                    >
                        采样平移
                    </button>
                    <button
                        type="button"
                        className="spike-button"
                        disabled={phase !== "ready"}
                        onClick={() => void runSample({ mode: "zoom" })}
                    >
                        采样缩放
                    </button>
                    <button
                        type="button"
                        className="spike-button"
                        disabled={phase !== "ready"}
                        onClick={() => void runSample({ mode: "fit" })}
                    >
                        全览压力
                    </button>
                </div>
            </header>

            <div className="spike-body">
                <aside className="spike-tree" aria-label="节点树">
                    <div className="spike-panel-title">
                        <span>模型总图</span>
                        <span className="spike-muted">1000 节点</span>
                    </div>
                    {graph.lanes.map((lane) => (
                        <LaneTreeGroup
                            key={lane.id}
                            lane={lane}
                            nodes={laneNodes.get(lane.id) ?? []}
                            selectedId={selected?.id ?? null}
                            onSelect={focusNode}
                        />
                    ))}
                </aside>

                <section className="spike-canvas" aria-label="总图画布">
                    <ReactFlow
                        nodes={nodes}
                        edges={edges}
                        nodeTypes={nodeTypes}
                        onNodesChange={onNodesChange}
                        onNodeClick={(_event, node) => {
                            const nodeId = node.id;
                            const original = graph.nodes.find((item) => item.id === nodeId) ?? null;
                            setSelected(original);
                        }}
                        onPaneClick={() => setSelected(null)}
                        onlyRenderVisibleElements
                        minZoom={0.02}
                        maxZoom={2}
                        fitView={false}
                        nodesFocusable={false}
                        edgesFocusable={false}
                        elevateNodesOnSelect={false}
                        proOptions={{ hideAttribution: false }}
                    >
                        <Background gap={24} size={1} color="rgba(148, 163, 184, 0.18)" />
                        <MiniMap
                            pannable
                            zoomable
                            nodeColor={(node) => {
                                const lane = (node.data as SpikeNodeData | undefined)?.lane;
                                return lane === "function" ? "#818cf8" : lane === "entry" ? "#2dd4bf" : "#fbbf24";
                            }}
                            maskColor="rgba(8, 11, 18, 0.72)"
                        />
                        <Controls showInteractive={false} />
                        <Panel position="top-left" className="spike-hud">
                            <strong>{totalNodes}</strong> 节点 · <strong>{edges.length}</strong> 边
                            <span className="spike-hud__sep" />
                            布局 {layoutMs}ms · 主线程停顿 {layoutMaxGapMs}ms
                            {lastSample ? (
                                <>
                                    <span className="spike-hud__sep" />
                                    {lastSample.mode} {lastSample.fps} fps · 最差帧 {lastSample.maxFrameGapMs}ms
                                </>
                            ) : null}
                        </Panel>
                    </ReactFlow>
                </section>

                <aside className="spike-inspector" aria-label="检查器与指标">
                    <div className="spike-panel-title">
                        <span>检查器</span>
                        <span className="spike-muted">只读</span>
                    </div>
                    {selected ? (
                        <dl className="spike-fields">
                            <dt>名称</dt>
                            <dd>{selected.label}</dd>
                            <dt>ID</dt>
                            <dd className="spike-code">{selected.id}</dd>
                            <dt>类型</dt>
                            <dd>{selected.kind}</dd>
                            <dt>层级</dt>
                            <dd>
                                L{selected.layer + 1} · 第 {selected.row + 1} 行
                            </dd>
                        </dl>
                    ) : (
                        <p className="spike-empty">在画布或左侧列表选择节点。</p>
                    )}

                    <div className="spike-divider" />
                    <div className="spike-panel-title">
                        <span>性能指标</span>
                        <span className="spike-muted">spike</span>
                    </div>
                    <dl className="spike-fields">
                        <dt>布局 Worker</dt>
                        <dd>{layoutMs} ms</dd>
                        <dt>主线程最大停顿</dt>
                        <dd>{layoutMaxGapMs} ms</dd>
                        <dt>JS 堆</dt>
                        <dd>{readHeapUsedMb() ?? "—"} MB</dd>
                        <dt>节点总数</dt>
                        <dd>{totalNodes}</dd>
                        <dt>采样次数</dt>
                        <dd>{samples.length}</dd>
                    </dl>

                    <div className="spike-divider" />
                    <div className="spike-panel-title">
                        <span>最近采样</span>
                    </div>
                    {lastSample ? (
                        <dl className="spike-fields">
                            <dt>模式</dt>
                            <dd>{lastSample.mode}</dd>
                            <dt>平均帧率</dt>
                            <dd className={lastSample.fps >= 30 ? "spike-good" : "spike-warn"}>{lastSample.fps} fps</dd>
                            <dt>帧数 / 时长</dt>
                            <dd>
                                {lastSample.frames} / {lastSample.durationMs}ms
                            </dd>
                            <dt>最差帧间隔</dt>
                            <dd>{lastSample.maxFrameGapMs} ms</dd>
                            <dt>视口内节点</dt>
                            <dd>{lastSample.visibleNodes}</dd>
                            <dt>采样时缩放</dt>
                            <dd>{lastSample.zoom}</dd>
                        </dl>
                    ) : (
                        <p className="spike-empty">点击顶部“采样平移/缩放”，记录 2 秒 rAF 帧率。</p>
                    )}

                    {error ? <p className="spike-error">{error}</p> : null}
                </aside>
            </div>

            <footer className="spike-statusbar">
                <span>
                    {graph.nodes.length} 节点 · {graph.edges.length} 边（层次 {edgeCounts.hierarchy} / 链接{" "}
                    {edgeCounts.link}）
                </span>
                <span>ELK layered · Worker · 只渲染视口</span>
                <span data-testid="spike-phase">{phase}</span>
            </footer>
        </div>
    );
}

function LaneTreeGroup({
    lane,
    nodes,
    selectedId,
    onSelect,
}: {
    lane: SpikeLane;
    nodes: SpikeNode[];
    selectedId: string | null;
    onSelect: (id: string) => void;
}) {
    return (
        <section className="spike-lane-group">
            <header className="spike-lane-header">
                <span className="spike-lane-dot" style={{ background: lane.color }} />
                <strong>{lane.label}</strong>
                <span className="spike-muted">{lane.count}</span>
            </header>
            <div className="spike-lane-list">
                {nodes.map((node) => (
                    <button
                        type="button"
                        key={node.id}
                        className={`spike-tree-item${selectedId === node.id ? " is-active" : ""}`}
                        onClick={() => onSelect(node.id)}
                    >
                        {node.label}
                    </button>
                ))}
            </div>
            <p className="spike-tree-more">
                仅显示前 {nodes.length} 项 · 共 {lane.count} 节点
            </p>
        </section>
    );
}

export default function CanvasSpike() {
    return (
        <ReactFlowProvider>
            <CanvasSpikeInner />
        </ReactFlowProvider>
    );
}
